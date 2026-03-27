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

  const allIds = [...new Set([...(project.defaultContextIds ?? []), ...threadContextIds])]
  if (allIds.length === 0) return ''

  const contexts = await getDb()
    .collection('contexts')
    .find({ id: { $in: allIds } })
    .toArray()

  if (contexts.length === 0) return ''

  return contexts
    .map((c) => `--- ${c.title} ---\n${c.content}`)
    .join('\n\n')
}
