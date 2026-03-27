import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { CreateContextSchema, UpdateContextSchema } from '@dialocus/shared'
import { getDb } from '../db.js'

function col() {
  return getDb().collection('contexts')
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
}
