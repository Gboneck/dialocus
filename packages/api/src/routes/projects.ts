import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CreateProjectSchema, UpdateProjectSchema } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir, slug as toSlug } from '../project-paths.js'

function col() {
  return getDb().collection('projects')
}

// Attach the per-machine resolved working directory to a project response. The
// absolute path is computed, not stored, so the frontend reads it off this field.
async function withResolvedDirectory<T extends Record<string, unknown>>(project: T): Promise<T & { resolvedDirectory: string }> {
  return { ...project, resolvedDirectory: await resolveProjectDir({ project }) }
}

export function registerProjectRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/projects', async (req, reply) => {
    const input = CreateProjectSchema.parse(req.body)
    const now = new Date().toISOString()
    // Record the machine-independent identity only. Directory creation on disk
    // belongs to bootstrap / the clone flow, not this programmatic escape hatch.
    const project = {
      id: uuid(),
      name: input.name,
      slug: input.slug ?? toSlug(input.name),
      createdAt: now,
      updatedAt: now,
    }
    await col().insertOne(project)
    return reply.code(201).send(await withResolvedDirectory(project))
  })

  app.get('/api/projects', async () => {
    const projects = await col().find().sort({ createdAt: 1 }).toArray()
    return Promise.all(projects.map(({ _id, ...p }) => withResolvedDirectory(p)))
  })

  app.get('/api/projects/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    const { _id, ...p } = project
    return withResolvedDirectory(p)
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
    return withResolvedDirectory(p)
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
    const docTypeEnum = z.enum(['product', 'engineering', 'product-zoomed', 'engineering-zoomed'])
    const parsed = docTypeEnum.safeParse(docType)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid docType' })

    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const filenameMap: Record<z.infer<typeof docTypeEnum>, string> = {
      product: 'PRODUCT.md',
      engineering: 'ENGINEERING.md',
      'product-zoomed': 'PRODUCT_ZOOMED.md',
      'engineering-zoomed': 'ENGINEERING_ZOOMED.md',
    }
    const filename = filenameMap[parsed.data]

    try {
      const content = await readFile(join(dir, filename), 'utf-8')
      return { content }
    } catch {
      return { content: '' }
    }
  })

  // Write a doc file to the project's working directory
  app.put('/api/projects/:id/docs/:docType', async (req, reply) => {
    const { id, docType } = req.params as { id: string; docType: string }
    const docTypeEnum = z.enum(['product', 'engineering', 'product-zoomed', 'engineering-zoomed'])
    const parsed = docTypeEnum.safeParse(docType)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid docType' })

    const body = z.object({ content: z.string() }).parse(req.body)

    const project = await col().findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await resolveProjectDir({ project })
    const filenameMap: Record<z.infer<typeof docTypeEnum>, string> = {
      product: 'PRODUCT.md',
      engineering: 'ENGINEERING.md',
      'product-zoomed': 'PRODUCT_ZOOMED.md',
      'engineering-zoomed': 'ENGINEERING_ZOOMED.md',
    }
    const filename = filenameMap[parsed.data]

    await writeFile(join(dir, filename), body.content, 'utf-8')
    return { ok: true }
  })
}
