import type { FastifyInstance } from 'fastify'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getDb } from '../db.js'
import { getConfig } from './global-config.js'
import type { GlobalConfig } from '@dialocus/shared'

const CONTEXT_FILES_SECTION = `

## Context Files
These files contain additional context. Read them AS NEEDED — do not load all upfront.
- PRODUCT.md — product overview, business rules, what's built vs missing
- ENGINEERING.md — how the system works, data flows, patterns
- docs/contexts/*.md — shared standards (frontend, etc.)

Read the relevant file when you need that context, not before.
`

function assembleClaudeMd({ config, productMd, engineeringMd }: {
  config: GlobalConfig
  productMd: string
  engineeringMd: string
}): string {
  let template = config.claudeMdTemplate || ''

  // Replace placeholders in template
  template = template.replace(/\{\{product\.md\}\}/g, productMd)
  template = template.replace(/\{\{engineering\.md\}\}/g, engineeringMd)
  template = template.replace(/\{\{frontend\.md\}\}/g, config.frontendMd)
  template = template.replace(/\{\{backend\.md\}\}/g, config.backendMd)

  // Build tools section
  if (config.tools.length > 0) {
    const toolsSection = config.tools
      .map((t) => `- **${t.name}**: ${t.description} (${t.path})`)
      .join('\n')
    template = template.replace(/\{\{tools\}\}/g, toolsSection)
  } else {
    template = template.replace(/\{\{tools\}\}/g, 'No tools configured.')
  }

  // Append lazy context loading convention
  template += CONTEXT_FILES_SECTION

  return template
}

async function readFileOrEmpty({ path }: { path: string }): Promise<string> {
  try {
    return await readFile(path, 'utf-8')
  } catch {
    return ''
  }
}

async function syncProject({ projectId, config }: { projectId: string; config: GlobalConfig }): Promise<boolean> {
  const project = await getDb().collection('projects').findOne({ id: projectId })
  if (!project?.workingDirectory && !project?.directory) return false

  const dir = (project.workingDirectory ?? project.directory) as string

  // Read PRODUCT.md and ENGINEERING.md from the filesystem (source of truth)
  const productMd = await readFileOrEmpty({ path: join(dir, 'PRODUCT.md') })
  const engineeringMd = await readFileOrEmpty({ path: join(dir, 'ENGINEERING.md') })

  // Write CLAUDE.md
  const claudeMd = assembleClaudeMd({ config, productMd, engineeringMd })
  await writeFile(join(dir, 'CLAUDE.md'), claudeMd, 'utf-8')

  // Write global standards files
  const docsDir = join(dir, 'docs', 'standards')
  await mkdir(docsDir, { recursive: true })

  if (config.frontendMd) {
    await writeFile(join(docsDir, 'frontend.md'), config.frontendMd, 'utf-8')
  }
  if (config.backendMd) {
    await writeFile(join(docsDir, 'backend.md'), config.backendMd, 'utf-8')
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
