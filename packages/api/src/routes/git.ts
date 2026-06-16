import type { FastifyInstance } from 'fastify'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { cloneProject, pullProject, getProjectGitStatus, isDirNonEmpty } from '../git-ops.js'

/**
 * "Set up project on this machine" — clone a project's code onto this host from
 * its stored `owner/repo`, or pull the latest into an existing checkout (T-071).
 * The HTTP surface over `git-ops.ts`; all paths resolve per-machine via T-070's
 * `resolveProjectDir`.
 *
 * Clone/pull are guarded by an in-memory busy set (single-user app, same pattern
 * as proposals/bootstrap): a second concurrent request gets a 409 rather than two
 * git processes racing on the same directory.
 */

// One git op (clone/pull) at a time per project.
const gitBusy = new Set<string>()

export function registerGitRoutes({ app }: { app: FastifyInstance }): void {
  // Status that drives the setup panel: dir exists? is it a repo? branch +
  // dirty/ahead/behind, plus the repo identity and resolved path.
  app.get('/api/projects/:id/git-status', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const status = await getProjectGitStatus({ dir })
    return { ...status, githubRepo: project.githubRepo ?? null, resolvedDirectory: dir }
  })

  // Clone the project onto this machine. The explicit multi-device setup action.
  app.post('/api/projects/:id/clone', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const ownerRepo = project.githubRepo as string | undefined
    if (!ownerRepo) {
      return reply.code(400).send({
        error: 'No git remote on record for this project — open it on the machine that has the checkout to record one.',
      })
    }

    const dir = await resolveProjectDir({ project })
    if (await isDirNonEmpty(dir)) {
      return reply.code(409).send({ error: `Directory already exists and is not empty: ${dir}` })
    }

    if (gitBusy.has(id)) return reply.code(409).send({ error: 'A git operation is already in progress' })
    gitBusy.add(id)
    try {
      const result = await cloneProject({ ownerRepo, dir })
      if (!result.ok) return reply.code(500).send({ error: result.error })
      const status = await getProjectGitStatus({ dir })
      return { ...status, githubRepo: ownerRepo, resolvedDirectory: dir }
    } finally {
      gitBusy.delete(id)
    }
  })

  // Pull the latest with `--ff-only`. A diverged/dirty tree fails and surfaces
  // git's message (409) — nothing is forced or discarded.
  app.post('/api/projects/:id/pull', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const status = await getProjectGitStatus({ dir })
    if (!status.isRepo) return reply.code(400).send({ error: 'No git repository on this machine — clone it first.' })

    if (gitBusy.has(id)) return reply.code(409).send({ error: 'A git operation is already in progress' })
    gitBusy.add(id)
    try {
      const result = await pullProject({ dir })
      // A non-fast-forward / dirty tree is an expected, actionable conflict (409),
      // not a server fault — surface git's stderr verbatim so the user resolves it.
      if (!result.ok) return reply.code(409).send({ error: result.error })
      const updated = await getProjectGitStatus({ dir })
      return { ...updated, githubRepo: project.githubRepo ?? null, resolvedDirectory: dir }
    } finally {
      gitBusy.delete(id)
    }
  })
}
