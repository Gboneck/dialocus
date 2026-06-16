import type { FastifyInstance } from 'fastify'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { getConfig } from './global-config.js'
import type { GlobalConfig } from '@dialocus/shared'

// Write CLAUDE.md + the global standards files into a project's directory from
// the global config. Exported so the bootstrap runner (T-059) drives the same
// sync path its `syncDocs` step needs instead of reimplementing it.
export async function syncProject({ projectId, config }: { projectId: string; config: GlobalConfig }): Promise<boolean> {
  const project = await getDb().collection('projects').findOne({ id: projectId })
  if (!project?.slug) return false

  const dir = await resolveProjectDir({ project })

  // Write CLAUDE.md directly from template (no placeholder replacement)
  await writeFile(join(dir, 'CLAUDE.md'), config.claudeMdTemplate || '', 'utf-8')

  // Write global standards files as siblings of CLAUDE.md
  if (config.frontendMd) {
    await writeFile(join(dir, 'FRONTEND.md'), config.frontendMd, 'utf-8')
  }
  if (config.backendMd) {
    await writeFile(join(dir, 'STANDARDS.md'), config.backendMd, 'utf-8')
  }
  if (config.deploymentMd) {
    await writeFile(join(dir, 'DEPLOYMENT.md'), config.deploymentMd, 'utf-8')
  }
  if (config.testSetupInstructionsMd) {
    await writeFile(join(dir, 'TEST_SETUP_INSTRUCTIONS.md'), config.testSetupInstructionsMd, 'utf-8')
  }

  return true
}

export function registerSyncRoutes({ app }: { app: FastifyInstance }): void {
  // Sync a single project
  app.post('/api/projects/:id/sync', async (req, reply) => {
    const { id } = req.params as { id: string }
    const config = await getConfig()
    const synced = await syncProject({ projectId: id, config })
    if (!synced) return reply.code(404).send({ error: 'Project not found or has no directory' })
    return { ok: true }
  })

  // Sync all projects
  app.post('/api/config/sync-all', async () => {
    const config = await getConfig()
    const projects = await getDb().collection('projects').find().toArray()
    let synced = 0
    const projectNames: string[] = []

    for (const project of projects) {
      const ok = await syncProject({ projectId: project.id as string, config })
      if (ok) {
        synced++
        projectNames.push(project.name as string)
      }
    }

    return { synced, projects: projectNames }
  })
}
