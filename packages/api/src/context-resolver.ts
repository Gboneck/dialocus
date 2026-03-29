import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getDb } from './db.js'

/**
 * Resolves the effective context text for a thread by combining
 * project default contexts and thread-specific contexts.
 * Gracefully skips missing/deleted contexts.
 */
export async function resolveContexts({ projectId, threadContextIds }: {
  projectId: string
  threadContextIds: string[]
}): Promise<string> {
  const project = await getDb().collection('projects').findOne({ id: projectId })
  if (!project) return ''

  // Load project context (from PRODUCT.md or DB)
  let projectContext = ''
  if (project.workingDirectory) {
    try {
      projectContext = await readFile(join(project.workingDirectory, 'PRODUCT.md'), 'utf-8')
    } catch {
      // PRODUCT.md doesn't exist yet — that's fine
    }
  } else {
    projectContext = project.context ?? ''
  }

  const parts: string[] = []

  if (projectContext.trim()) {
    parts.push(`# Project Context\n\n${projectContext}`)
  }

  // Load context library docs
  const allIds = [...new Set([...(project.defaultContextIds ?? []), ...threadContextIds])]
  if (allIds.length > 0) {
    const contexts = await getDb()
      .collection('contexts')
      .find({ id: { $in: allIds } })
      .toArray()

    if (contexts.length > 0) {
      parts.push(contexts.map((c) => `--- ${c.title} ---\n${c.content}`).join('\n\n'))
    }
  }

  return parts.join('\n\n')
}
