import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CreateContextSchema, UpdateContextSchema } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('contexts')
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function registerContextRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/contexts', async (req, reply) => {
    const input = CreateContextSchema.parse(req.body)
    const now = new Date().toISOString()
    const context = {
      id: uuid(),
      title: input.title,
      content: input.content,
      createdAt: now,
      updatedAt: now,
    }
    await col().insertOne(context)
    return reply.code(201).send(context)
  })

  app.get('/api/contexts', async (req) => {
    const { q } = req.query as { q?: string }
    let filter = {}
    if (q) {
      const regex = new RegExp(q, 'i')
      filter = { $or: [{ title: { $regex: regex } }, { content: { $regex: regex } }] }
    }
    const contexts = await col().find(filter).sort({ updatedAt: -1 }).toArray()
    return contexts.map(({ _id, ...c }) => c)
  })

  app.get('/api/contexts/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const context = await col().findOne({ id })
    if (!context) return reply.code(404).send({ error: 'Context not found' })
    const { _id, ...c } = context
    return c
  })

  app.put('/api/contexts/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = UpdateContextSchema.parse(req.body)
    const result = await col().findOneAndUpdate(
      { id },
      { $set: { ...input, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Context not found' })
    const { _id, ...c } = result
    return c
  })

  app.delete('/api/contexts/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const result = await col().deleteOne({ id })
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Context not found' })
    return reply.code(204).send()
  })

  app.post('/api/sync-contexts', async () => {
    const contexts = await col().find().sort({ title: 1 }).toArray()
    const projects = await getDb().collection('projects').find({ workingDirectory: { $exists: true, $ne: '' } }).toArray()

    const syncedProjects: string[] = []

    for (const project of projects) {
      const dir = project.workingDirectory as string
      const contextsDir = join(dir, 'docs', 'contexts')
      await mkdir(contextsDir, { recursive: true })

      // Write each context as a markdown file
      for (const ctx of contexts) {
        const filename = `${slugify(ctx.title as string)}.md`
        await writeFile(join(contextsDir, filename), ctx.content as string, 'utf-8')
      }

      // Update CLAUDE.md Context Files section
      const claudeMdPath = join(dir, 'CLAUDE.md')
      let claudeMd = ''
      try {
        claudeMd = await readFile(claudeMdPath, 'utf-8')
      } catch {
        // No CLAUDE.md — skip updating it
        syncedProjects.push(project.name as string)
        continue
      }

      const contextFilesList = contexts
        .map((ctx) => `- \`docs/contexts/${slugify(ctx.title as string)}.md\` — ${ctx.title}`)
        .join('\n')
      const newSection = `## Context Files\n\nRead these before relevant work:\n${contextFilesList}\n`

      const sectionRegex = /## Context Files[\s\S]*?(?=\n## |\n---\s*$|$)/
      if (sectionRegex.test(claudeMd)) {
        claudeMd = claudeMd.replace(sectionRegex, newSection.trimEnd())
      } else {
        claudeMd = claudeMd.trimEnd() + '\n\n' + newSection
      }

      await writeFile(claudeMdPath, claudeMd, 'utf-8')
      syncedProjects.push(project.name as string)
    }

    return { synced: contexts.length * syncedProjects.length, projects: syncedProjects }
  })
}
