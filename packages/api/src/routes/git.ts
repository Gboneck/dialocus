import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { cloneProject, pullProject, getProjectGitStatus, isDirNonEmpty, getProjectDiff, commitAndPush } from '../git-ops.js'
import { installDeps } from '../deps-ops.js'

/**
 * "Set up project on this machine" — clone a project's code onto this host from
 * its stored `owner/repo`, pull the latest into an existing checkout (T-071), and
 * install its dependencies (T-078). The HTTP surface over `git-ops.ts` +
 * `deps-ops.ts`; all paths resolve per-machine via T-070's `resolveProjectDir`.
 * Network ops (clone/pull/push) run as the project's linked `githubAccount`
 * when one is set (T-100) — git-ops resolves that login's GH_TOKEN and fails
 * with a login-naming error if it isn't authed on this host.
 *
 * Every checkout-mutating op (clone/pull/setup/install) is guarded by one in-memory
 * busy set per project (single-user app, same pattern as proposals/bootstrap): a
 * second concurrent request gets a 409 rather than two processes racing the same
 * directory. Install shares the set with the git ops so a clone can't race an
 * install on the same dir.
 */

// One checkout-mutating op (clone/pull/setup/install) at a time per project.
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
      const result = await cloneProject({ ownerRepo, dir, githubAccount: project.githubAccount as string | undefined })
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
      const result = await pullProject({ dir, githubAccount: project.githubAccount as string | undefined })
      // A non-fast-forward / dirty tree is an expected, actionable conflict (409),
      // not a server fault — surface git's stderr verbatim so the user resolves it.
      if (!result.ok) return reply.code(409).send({ error: result.error })
      const updated = await getProjectGitStatus({ dir })
      return { ...updated, githubRepo: project.githubRepo ?? null, resolvedDirectory: dir }
    } finally {
      gitBusy.delete(id)
    }
  })

  // The uncommitted working-tree diff for the Git tab's diff viewer (T-087).
  // Read-only — does not mutate the checkout, so no busy guard. `branch`/`dirty`
  // ride along (from status) to give the panel context next to the diff.
  app.get('/api/projects/:id/git/diff', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const status = await getProjectGitStatus({ dir })
    if (!status.isRepo) return reply.code(400).send({ error: 'No git repository on this machine — clone it first.' })

    const diff = await getProjectDiff({ dir })
    return { ...diff, branch: status.branch, dirty: status.dirty }
  })

  // Stage-all, commit, and push the current branch (T-087). Shares `gitBusy` with
  // clone/pull/setup/install so a commit can't race another checkout-mutating op.
  // A failed commit/push is an expected, actionable git state (409, not a 500):
  // the body carries git's stderr plus the committed/pushed flags so the UI can
  // tell "nothing to commit" from "committed but push rejected".
  app.post('/api/projects/:id/git/commit-push', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { message } = z.object({ message: z.string().min(1) }).parse(req.body)

    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const status = await getProjectGitStatus({ dir })
    if (!status.isRepo) return reply.code(400).send({ error: 'No git repository on this machine — clone it first.' })

    if (gitBusy.has(id)) return reply.code(409).send({ error: 'A git operation is already in progress' })
    gitBusy.add(id)
    try {
      const result = await commitAndPush({ dir, message, githubAccount: project.githubAccount as string | undefined })
      if (!result.ok) {
        return reply.code(409).send({ error: result.error, committed: result.committed, pushed: result.pushed })
      }
      const updated = await getProjectGitStatus({ dir })
      return { ...updated, githubRepo: project.githubRepo ?? null, resolvedDirectory: dir, committed: true, pushed: true }
    } finally {
      gitBusy.delete(id)
    }
  })

  // "Set up on this machine" (T-078): clone-if-absent then install dependencies —
  // the one-action path to make a project runnable on a fresh host. An existing
  // checkout skips the clone (`cloned: false` so the UI can say "already present")
  // and just (re)installs. The global one-button orchestrator fans out over this
  // route, so there's a single "set up a project" code path.
  app.post('/api/projects/:id/setup', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const ownerRepo = project.githubRepo as string | undefined
    const dir = await resolveProjectDir({ project })

    if (gitBusy.has(id)) return reply.code(409).send({ error: 'A setup operation is already in progress' })
    gitBusy.add(id)
    try {
      let cloned = false
      if (!(await isDirNonEmpty(dir))) {
        if (!ownerRepo) {
          return reply.code(400).send({
            error: 'No git remote on record for this project — open it on the machine that has the checkout to record one.',
          })
        }
        const clone = await cloneProject({ ownerRepo, dir, githubAccount: project.githubAccount as string | undefined })
        if (!clone.ok) return reply.code(500).send({ error: clone.error })
        cloned = true
      }

      const install = await installDeps({ dir })
      const status = await getProjectGitStatus({ dir })
      return { ...status, githubRepo: ownerRepo ?? null, resolvedDirectory: dir, cloned, install }
    } finally {
      gitBusy.delete(id)
    }
  })

  // Install dependencies into an existing checkout (T-078) — the re-runnable action
  // for a project that's already present. Requires the checkout to exist; setup is
  // the path that clones first.
  app.post('/api/projects/:id/install', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    if (!(await isDirNonEmpty(dir))) {
      return reply.code(400).send({ error: 'No checkout on this machine — set it up first.' })
    }

    if (gitBusy.has(id)) return reply.code(409).send({ error: 'A setup operation is already in progress' })
    gitBusy.add(id)
    try {
      const install = await installDeps({ dir })
      const status = await getProjectGitStatus({ dir })
      return { ...status, githubRepo: project.githubRepo ?? null, resolvedDirectory: dir, cloned: false, install }
    } finally {
      gitBusy.delete(id)
    }
  })
}
