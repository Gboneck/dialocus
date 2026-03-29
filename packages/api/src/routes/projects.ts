import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CreateProjectSchema, UpdateProjectSchema } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('projects')
}

export function registerProjectRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/projects', async (req, reply) => {
    const input = CreateProjectSchema.parse(req.body)
    const now = new Date().toISOString()
    const project = {
      id: uuid(),
      name: input.name,
      workingDirectory: input.workingDirectory,
      fePort: input.fePort,
      bePort: input.bePort,
      defaultContextIds: input.defaultContextIds ?? [],
      createdAt: now,
      updatedAt: now,
    }
    await col().insertOne(project)
    return reply.code(201).send(project)
  })

  app.get('/api/projects', async () => {
    const projects = await col().find().sort({ createdAt: 1 }).toArray()
    return projects.map(({ _id, ...p }) => p)
  })

  app.get('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    const { _id, ...p } = project
    return p
  })

  app.put('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = UpdateProjectSchema.parse(req.body)
    const update: Record<string, unknown> = { ...input, updatedAt: new Date().toISOString() }
    // Handle nullable fields — null means unset
    if (input.workingDirectory === null) {
      update.workingDirectory = undefined
    }
    if (input.fePort === null) {
      update.fePort = undefined
    }
    if (input.bePort === null) {
      update.bePort = undefined
    }
    const result = await col().findOneAndUpdate(
      { id },
      { $set: update },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Project not found' })
    const { _id, ...p } = result
    return p
  })

  const docTypeMap: Record<string, { filename: string; dbField: string }> = {
    product: { filename: 'PRODUCT.md', dbField: 'productContext' },
    engineering: { filename: 'ENGINEERING.md', dbField: 'engineeringContext' },
  }

  app.get('/api/projects/:id/docs/:docType', async (req, reply) => {
    const { id, docType } = req.params as { id: string; docType: string }
    const docConfig = docTypeMap[docType]
    if (!docConfig) return reply.code(400).send({ error: 'Invalid docType — must be "product" or "engineering"' })

    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    if (project.workingDirectory) {
      try {
        const content = await readFile(join(project.workingDirectory, docConfig.filename), 'utf-8')
        return { content, source: 'file', wordCount: content.split(/\s+/).filter(Boolean).length }
      } catch {
        return { content: '', source: 'file', wordCount: 0 }
      }
    }

    const content = (project[docConfig.dbField] as string) ?? ''
    return { content, source: 'db', wordCount: content.split(/\s+/).filter(Boolean).length }
  })

  app.put('/api/projects/:id/docs/:docType', async (req, reply) => {
    const { id, docType } = req.params as { id: string; docType: string }
    const docConfig = docTypeMap[docType]
    if (!docConfig) return reply.code(400).send({ error: 'Invalid docType — must be "product" or "engineering"' })

    const { content } = req.body as { content: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    if (project.workingDirectory) {
      await writeFile(join(project.workingDirectory, docConfig.filename), content, 'utf-8')
    } else {
      await col().updateOne({ id }, { $set: { [docConfig.dbField]: content, updatedAt: new Date().toISOString() } })
    }

    return { ok: true }
  })

  app.delete('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const result = await col().deleteOne({ id })
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Project not found' })
    // Cascade: delete threads and their messages
    const threads = await getDb().collection('threads').find({ projectId: id }).toArray()
    const threadIds = threads.map((t) => t.id)
    if (threadIds.length > 0) {
      await getDb().collection('messages').deleteMany({ threadId: { $in: threadIds } })
      await getDb().collection('threads').deleteMany({ projectId: id })
    }
    return reply.code(204).send()
  })
}
