import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getDb } from './db.js'

async function loadDoc({ project, filename, dbField }: {
  project: Record<string, unknown>
  filename: string
  dbField: string
}): Promise<string> {
  if (project.workingDirectory) {
    try {
      return await readFile(join(project.workingDirectory as string, filename), 'utf-8')
    } catch {
      return ''
    }
  }
  return (project[dbField] as string) ?? ''
}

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

  const productContext = await loadDoc({ project, filename: 'PRODUCT.md', dbField: 'productContext' })
  const engineeringContext = await loadDoc({ project, filename: 'ENGINEERING.md', dbField: 'engineeringContext' })

  const parts: string[] = []

  if (productContext.trim()) {
    parts.push(`# Product Context (PRODUCT.md)\n\n${productContext}`)
  }

  if (engineeringContext.trim()) {
    parts.push(`# Engineering Context (ENGINEERING.md)\n\n${engineeringContext}`)
  }

  // Load context library docs
  const allIds = [...new Set([...(project.defaultContextIds ?? []) as string[], ...threadContextIds])]
  if (allIds.length > 0) {
    const contexts = await getDb()
      .collection('contexts')
      .find({ id: { $in: allIds } })
      .toArray()

    if (contexts.length > 0) {
      parts.push('# Context Library\n\n' + contexts.map((c) => `--- ${c.title} ---\n${c.content}`).join('\n\n'))
    }
  }

  return parts.join('\n\n')
}
