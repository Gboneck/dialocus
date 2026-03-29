import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { CreateThreadSchema } from '@dialocus/shared'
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
      mode: input.mode,
      title: input.title,
      claudeSessionId: null,
      messages: [],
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

  app.delete('/api/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const result = await col().deleteOne({ id })
    if (result.deletedCount === 0) return reply.code(404).send({ error: 'Thread not found' })
    return reply.code(204).send()
  })
}
