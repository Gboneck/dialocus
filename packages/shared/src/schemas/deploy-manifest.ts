import { z } from 'zod'

/**
 * The machine-readable contract for the canonical deploy blueprint.
 *
 * Lives in `templates/deploy/deploy-manifest.json` and is copied into each
 * managed project. The secrets store (T-053) reads it to know which secrets a
 * project must provide; the deploy dashboard (T-054) reads it to scaffold
 * templates and surface missing params. Validating against this schema keeps
 * both consumers honest instead of re-deriving the shape.
 */

export const DeploySecretSchema = z.object({
  name: z.string().min(1),
  required: z.boolean(),
  description: z.string(),
})

export type DeploySecret = z.infer<typeof DeploySecretSchema>

export const DeployParamSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
})

export type DeployParam = z.infer<typeof DeployParamSchema>

export const DeployManifestSchema = z.object({
  secrets: z.array(DeploySecretSchema),
  params: z.array(DeployParamSchema),
})

export type DeployManifest = z.infer<typeof DeployManifestSchema>
