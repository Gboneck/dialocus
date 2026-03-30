import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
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
      directory: input.directory,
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
    const update = { ...input, updatedAt: new Date().toISOString() }
    const result = await col().findOneAndUpdate(
      { id },
      { $set: update },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Project not found' })
    const { _id, ...p } = result
    return p
  })

  app.delete('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const result = await col().deleteOne({ id })
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Project not found' })
    // Cascade: delete threads for this project
    await getDb().collection('threads').deleteMany({ projectId: id })
    return reply.code(204).send()
  })

  // Read a doc file (PRODUCT.md or ENGINEERING.md) from the project's working directory
  app.get('/api/projects/:id/docs/:docType', async (req, reply) => {
    const { id, docType } = req.params as { id: string; docType: string }
    const parsed = z.enum(['product', 'engineering']).safeParse(docType)
    if (!parsed.success) return reply.code(400).send({ error: 'docType must be "product" or "engineering"' })

    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = (project.workingDirectory ?? project.directory) as string
    const filename = parsed.data === 'product' ? 'PRODUCT.md' : 'ENGINEERING.md'

    try {
      const content = await readFile(join(dir, filename), 'utf-8')
      return { content }
    } catch {
      return { content: '' }
    }
  })

  // Write a doc file (PRODUCT.md or ENGINEERING.md) to the project's working directory
  app.put('/api/projects/:id/docs/:docType', async (req, reply) => {
    const { id, docType } = req.params as { id: string; docType: string }
    const parsed = z.enum(['product', 'engineering']).safeParse(docType)
    if (!parsed.success) return reply.code(400).send({ error: 'docType must be "product" or "engineering"' })

    const body = z.object({ content: z.string() }).parse(req.body)

    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = (project.workingDirectory ?? project.directory) as string
    const filename = parsed.data === 'product' ? 'PRODUCT.md' : 'ENGINEERING.md'

    await writeFile(join(dir, filename), body.content, 'utf-8')
    return { ok: true }
  })
}
