import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { CreateThreadSchema, UpdateThreadSchema } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('threads')
}

export function registerThreadRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/projects/:projectId/threads', async (req, reply) => {
    const { projectId } = req.params as { projectId: string }
    const project = await getDb().collection('projects').findOne({ id: projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })
    const input = CreateThreadSchema.parse(req.body)
    const now = new Date().toISOString()
    const thread = {
      id: uuid(),
      projectId,
      title: input.title,
      engineerMode: false,
      contextIds: input.contextIds ?? [],
      compressedMemory: null,
      createdAt: now,
      updatedAt: now,
    }
    await col().insertOne(thread)
    return reply.code(201).send(thread)
  })

  app.get('/api/projects/:projectId/threads', async (req) => {
    const { projectId } = req.params as { projectId: string }
    const threads = await col().find({ projectId }).sort({ createdAt: -1 }).toArray()
    return threads.map(({ _id, ...t }) => t)
  })

  app.get('/api/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const thread = await col().findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })
    const { _id, ...t } = thread
    return t
  })

  app.put('/api/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = UpdateThreadSchema.parse(req.body)

    // If enabling engineer mode, verify project has working directory
    if (input.engineerMode === true) {
      const thread = await col().findOne({ id })
      if (!thread) return reply.code(404).send({ error: 'Thread not found' })
      const project = await getDb().collection('projects').findOne({ id: thread.projectId })
      if (!project?.workingDirectory) {
        return reply.code(400).send({ error: 'Cannot enable engineer mode: project has no working directory' })
      }
    }

    const result = await col().findOneAndUpdate(
      { id },
      { $set: { ...input, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Thread not found' })
    const { _id, ...t } = result
    return t
  })

  app.delete('/api/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const result = await col().deleteOne({ id })
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Thread not found' })
    await getDb().collection('messages').deleteMany({ threadId: id })
    return reply.code(204).send()
  })
}
