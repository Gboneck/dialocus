import { z } from 'zod'

/**
 * Host-level secrets ENCRYPTION KEY (T-074). This is the AES master key that
 * unlocks every project's encrypted secrets — distinct from the per-project secret
 * VALUES (see secrets-store). The key comes from `DIALOCUS_SECRETS_KEY` (env) or a
 * per-host `~/.dialocus/secrets-key` file; env wins. These shapes back the
 * `/api/secrets/key*` endpoints that let the UI set/reveal it.
 */

// Where the active key is sourced. `env` (the env var) takes precedence over
// `file` (the UI-settable per-host file).
export const SecretsKeySourceSchema = z.enum(['env', 'file'])
export type SecretsKeySource = z.infer<typeof SecretsKeySourceSchema>

// Whether this host can decrypt secrets, and where the key comes from. Never
// carries the key value — Global Settings reads this to render lock state.
export const SecretsKeyStatusSchema = z.object({
  configured: z.boolean(),
  source: SecretsKeySourceSchema.nullable(),
})
export type SecretsKeyStatus = z.infer<typeof SecretsKeyStatusSchema>

// Set request: mint a strong key server-side (`generate`) OR adopt a pasted one
// (`key`, to unlock a second machine with the first machine's key). The route
// enforces exactly-one-path and the minimum length with clear messages.
export const SetSecretsKeySchema = z.object({
  generate: z.boolean().optional(),
  key: z.string().optional(),
})
export type SetSecretsKeyInput = z.infer<typeof SetSecretsKeySchema>

// What set and reveal return: the active key and its source. The set path returns
// it so the UI can show it once for copying (essential for the generate path).
export const SecretsKeyValueSchema = z.object({
  key: z.string(),
  source: SecretsKeySourceSchema,
})
export type SecretsKeyValue = z.infer<typeof SecretsKeyValueSchema>
