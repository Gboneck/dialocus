import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { mkdir, rm } from 'fs/promises'
import path from 'path'
import { pipeline } from 'stream/promises'
import { createWriteStream } from 'fs'
import { CreateThreadSchema, UpdateThreadModelSchema, UpdateThreadEffortSchema } from '@dialocus/shared'
import type { Message, Effort } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { summarizeMessages } from '../claude-runner.js'
import { getConfig } from './global-config.js'

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
])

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
      // Null → the thread tracks the global chat default; a value pins this thread.
      model: input.model ?? null,
      // Effort always starts on the global default; overridable later via PUT /effort.
      effort: null,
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

  // Edit a thread's chat model override. Does NOT reset claudeSessionId — the next
  // --resume turn simply runs under the new model (T-090).
  app.put('/api/threads/:id/model', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { model } = UpdateThreadModelSchema.parse(req.body)

    const now = new Date().toISOString()
    const result = await col().findOneAndUpdate(
      { id },
      { $set: { model, updatedAt: now } },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Thread not found' })

    const { _id, ...thread } = result
    return thread
  })

  // Edit a thread's chat effort override. Like the model route, does NOT reset
  // claudeSessionId — the next --resume turn simply runs at the new effort (T-101).
  app.put('/api/threads/:id/effort', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { effort } = UpdateThreadEffortSchema.parse(req.body)

    const now = new Date().toISOString()
    const result = await col().findOneAndUpdate(
      { id },
      { $set: { effort, updatedAt: now } },
      { returnDocument: 'after' },
    )
    if (!result) return reply.code(404).send({ error: 'Thread not found' })

    const { _id, ...thread } = result
    return thread
  })

  app.delete('/api/threads/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const thread = await col().findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    const cwd = project ? await resolveProjectDir({ project }) : null

    await col().deleteOne({ id })

    if (cwd) {
      const uploadsDir = path.join(cwd, '.dialocus', 'uploads', id)
      await rm(uploadsDir, { recursive: true, force: true })
    }

    return reply.code(204).send()
  })

  app.post('/api/threads/:id/upload', async (req, reply) => {
    const { id } = req.params as { id: string }
    const thread = await col().findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const cwd = await resolveProjectDir({ project })

    const data = await req.file()
    if (!data) return reply.code(400).send({ error: 'No file provided' })

    if (!ALLOWED_MIME_TYPES.has(data.mimetype)) {
      return reply.code(400).send({ error: `Unsupported file type: ${data.mimetype}` })
    }

    const uploadsDir = path.join(cwd, '.dialocus', 'uploads', id)
    await mkdir(uploadsDir, { recursive: true })

    const filename = `${uuid()}-${data.filename}`
    const filePath = path.join(uploadsDir, filename)

    await pipeline(data.file, createWriteStream(filePath))

    return reply.send({ path: filePath, filename: data.filename })
  })

  app.post('/api/threads/:id/compress', async (req, reply) => {
    const { id } = req.params as { id: string }
    const thread = await col().findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const messages = thread.messages as Message[]
    if (messages.length <= 5) {
      return reply.code(400).send({ error: 'Not enough messages to compress' })
    }

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const cwd = await resolveProjectDir({ project })
    const config = await getConfig()
    const toCompress = messages.slice(0, -5)
    const toKeep = messages.slice(-5)

    const summaryText = await summarizeMessages({ messages: toCompress, cwd, model: config.summarizeModel })

    const now = new Date().toISOString()
    const newThread = {
      id: uuid(),
      projectId: thread.projectId as string,
      mode: thread.mode as string,
      title: thread.title as string,
      claudeSessionId: null,
      // Carry the model/effort overrides so a downshifted thread stays downshifted post-compress.
      model: (thread.model ?? null) as string | null,
      effort: (thread.effort ?? null) as Effort | null,
      messages: [
        { role: 'assistant' as const, content: summaryText, timestamp: now },
        ...toKeep,
      ],
      createdAt: now,
      updatedAt: now,
    }

    await col().insertOne(newThread)
    await col().updateOne(
      { id },
      { $set: { title: thread.title + ' - archive', updatedAt: now } },
    )

    const { _id, ...result } = newThread as any
    return reply.code(201).send(result)
  })
}
