import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto'
import { readKeyFile } from './secrets-key-file.js'

/**
 * Symmetric encryption for secret VALUES at rest in Mongo (T-072).
 *
 * The key material is a passphrase that is the SAME secret on every machine,
 * because it decrypts ciphertext that lives in the shared DB. It comes from one of
 * two sources, env winning (T-074): `DIALOCUS_SECRETS_KEY` if set, otherwise the
 * per-host `~/.dialocus/secrets-key` file (settable from the UI — see
 * secrets-key-file.ts and the `/api/secrets/key*` endpoints). An env-configured
 * host behaves exactly as it did before; the file just gives a fresh machine a way
 * to be unlocked without editing a shell.
 *
 * Format: AES-256-GCM with a random 12-byte IV per call. `encryptValue` returns a
 * self-describing `iv:authTag:ciphertext` string (three base64 segments) so a value
 * round-trips with no external metadata. A wrong key or tampering fails the auth
 * tag on decrypt (throws) rather than returning garbage.
 *
 * NEVER log the passphrase, the derived key, or any plaintext secret value.
 */

// Domain-separation salt for the scrypt KDF. NOT secret — its job is to make this
// app's derived key distinct from any other use of the same passphrase. The real
// protection is the per-value random IV + the auth tag, not the salt's secrecy.
const KDF_SALT = 'dialocus-secrets-v1'
const KEY_BYTES = 32 // AES-256
const IV_BYTES = 12 // GCM standard nonce length

// Thrown when a read/write is attempted with no key configured. Callers map this
// to a clean 400 "Secrets locked" rather than a 500/stacktrace.
export class SecretsLockedError extends Error {
  constructor() {
    super('Secrets locked: no encryption key set on this machine')
    this.name = 'SecretsLockedError'
  }
}

// Cache the derived key per passphrase so scrypt (deliberately slow) runs once,
// not on every value. Keyed by the passphrase string, so a key newly set through
// the UI derives correctly on the next call with no extra cache work — the new
// passphrase simply misses this cache once and re-derives.
let cached: { passphrase: string; key: Buffer } | null = null

function deriveKey(passphrase: string): Buffer {
  if (cached && cached.passphrase === passphrase) return cached.key
  const key = scryptSync(passphrase, KDF_SALT, KEY_BYTES)
  cached = { passphrase, key }
  return key
}

function passphrase(): string {
  const fromEnv = process.env.DIALOCUS_SECRETS_KEY
  if (fromEnv) return fromEnv
  const fromFile = readKeyFile()
  if (fromFile) return fromFile
  throw new SecretsLockedError()
}

// Where the active key comes from, env winning — `null` when the feature is locked.
// Powers the key-status endpoint and the set/reveal precedence checks.
export function secretsKeySource(): 'env' | 'file' | null {
  if (process.env.DIALOCUS_SECRETS_KEY) return 'env'
  if (readKeyFile()) return 'file'
  return null
}

export function isSecretsKeyConfigured(): boolean {
  return secretsKeySource() !== null
}

// Fail cleanly before doing any work when the feature is locked. The secrets store
// calls this at the top of read/write; routes map the thrown error to a 400.
export function assertSecretsAvailable(): void {
  if (!isSecretsKeyConfigured()) throw new SecretsLockedError()
}

export function encryptValue(plaintext: string): string {
  const key = deriveKey(passphrase())
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`
}

export function decryptValue(packed: string): string {
  const key = deriveKey(passphrase())
  const [ivB64, tagB64, ctB64] = packed.split(':')
  if (!ivB64 || !tagB64 || ctB64 === undefined) {
    throw new Error('Malformed encrypted secret (expected iv:authTag:ciphertext)')
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf-8')
}
