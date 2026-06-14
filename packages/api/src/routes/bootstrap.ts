import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { BootstrapParamsSchema, ManualSecretsSchema, BOOTSTRAP_STEP_KEYS } from '@dialocus/shared'
import { getConfig } from './global-config.js'
import { deriveBootstrapParams, expandHome } from '../bootstrap/derive.js'
import {
  startBootstrapRun,
  getBootstrapRun,
  abortBootstrapRun,
  resumeBootstrapRun,
  teardownBootstrapResources,
} from '../bootstrap/runner.js'

/**
 * HTTP surface for the bootstrap run (T-059). Thin: parse the body, call the
 * runner, return the run. Execution is async — clients poll `GET` while the run
 * advances. Teardown is the only destructive endpoint and is per-resource and
 * explicit. Secret VALUES enter only on start/resume and are never echoed back.
 */
export function registerBootstrapRoutes({ app }: { app: FastifyInstance }): void {
  // Propose editable params from a project name + global config. The wizard shows
  // these, the user tweaks, then POSTs them to /api/bootstrap.
  app.post('/api/provisioning/derive', async (req, reply) => {
    const { name } = z.object({ name: z.string().min(1) }).parse(req.body ?? {})
    const config = await getConfig()
    // Resolve `~` so the configured root is a real filesystem path, then require it
    // to be absolute — without this an empty/relative root would yield a broken
    // project directory (or a crash) deep in the run instead of a clear 400 here.
    const projectsRoot = expandHome(config.projectsRoot)
    if (!isAbsolute(projectsRoot)) {
      return reply
        .code(400)
        .send({ error: 'Set a Projects Root (absolute path) in Global Settings before creating a project' })
    }
    // Short suffix so globally-unique ids (GCP/Firebase/hosting) don't collide.
    const suffix = randomBytes(2).toString('hex')
    return deriveBootstrapParams({
      name,
      suffix,
      projectsRoot,
      atlasProjectId: config.atlasProjectId,
      atlasClusterName: config.atlasClusterName,
    })
  })

  // Start a run: creates the run + project record, kicks off execution, returns
  // the run immediately.
  app.post('/api/bootstrap', async (req) => {
    const { params, manualSecrets } = z
      .object({ params: BootstrapParamsSchema, manualSecrets: ManualSecretsSchema })
      .parse(req.body ?? {})
    return startBootstrapRun({ params, manualSecrets })
  })

  // Current run state for polling.
  app.get('/api/bootstrap/:projectId', async (req, reply) => {
    const { projectId } = req.params as { projectId: string }
    const run = await getBootstrapRun({ projectId })
    if (!run) return reply.code(404).send({ error: 'No bootstrap run for this project' })
    return run
  })

  // Halt before the next step (kills any in-flight CLI). Does NOT tear anything down.
  app.post('/api/bootstrap/:projectId/abort', async (req, reply) => {
    const { projectId } = req.params as { projectId: string }
    const run = await abortBootstrapRun({ projectId })
    if (!run) return reply.code(404).send({ error: 'No bootstrap run for this project' })
    return run
  })

  // Re-enter execution at the first non-succeeded step. Optionally re-supply manual
  // secrets (needed if the run was resumed in a fresh process).
  app.post('/api/bootstrap/:projectId/resume', async (req, reply) => {
    const { projectId } = req.params as { projectId: string }
    const { manualSecrets } = z.object({ manualSecrets: ManualSecretsSchema.optional() }).parse(req.body ?? {})
    const run = await resumeBootstrapRun({ projectId, manualSecrets })
    if (!run) return reply.code(404).send({ error: 'No bootstrap run for this project' })
    return run
  })

  // Destroy selected created resources; each torn-down step flips back to pending.
  app.post('/api/bootstrap/:projectId/teardown', async (req, reply) => {
    const { projectId } = req.params as { projectId: string }
    const { stepKeys } = z.object({ stepKeys: z.array(z.enum(BOOTSTRAP_STEP_KEYS)).min(1) }).parse(req.body ?? {})
    const result = await teardownBootstrapResources({ projectId, stepKeys })
    if (!result) return reply.code(404).send({ error: 'No bootstrap run for this project' })
    return result
  })
}
