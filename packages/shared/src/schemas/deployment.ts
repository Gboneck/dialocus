import { z } from 'zod'

/**
 * A single deploy attempt, recorded in the `deployments` Mongo collection.
 *
 * Dialocus does not deploy — GitHub Actions does. A deployment row is the
 * trigger + observability record: what SHA was dispatched, which workflow run
 * GitHub assigned it, and the run's current state. State is refreshed lazily on
 * read from `gh run view` (no background worker), so `status` trails GitHub by
 * one read.
 *
 *   queued / in_progress → success / failed / cancelled
 *
 * `workflowRunId`/`runUrl` are nullable because `gh workflow run` doesn't return
 * a run id; we capture it by polling `gh run list` right after dispatch, and the
 * capture can miss.
 */
export const DeployStatusSchema = z.enum([
  'queued',
  'in_progress',
  'success',
  'failed',
  'cancelled',
])

export type DeployStatus = z.infer<typeof DeployStatusSchema>

export const DeploymentSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  sha: z.string(),
  ref: z.string(),
  triggeredAt: z.string().datetime(),
  workflowRunId: z.number().nullable(),
  runUrl: z.string().nullable(),
  status: DeployStatusSchema,
  conclusion: z.string().nullable(),
})

export type Deployment = z.infer<typeof DeploymentSchema>
