import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { SendMessageSchema } from '@dialocus/shared'
import type { Mode, Message } from '@dialocus/shared'
import { getDb } from '../db.js'
import { runClaude } from '../claude-runner.js'

export function registerChatRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/threads/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = SendMessageSchema.parse(req.body)

    const thread = await getDb().collection('threads').findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const mode = thread.mode as Mode
    const cwd = (project.workingDirectory ?? project.directory) as string
    const sessionId = thread.claudeSessionId as string | null
    const turnKey = uuid()

    // Store user message
    const userMessage: Message = {
      role: 'user',
      content: input.content,
      timestamp: new Date().toISOString(),
    }
    await getDb().collection('threads').updateOne(
      { id },
      {
        $push: { messages: userMessage } as any,
        $set: { updatedAt: new Date().toISOString() },
      },
    )

    // Spawn Claude in background (not awaited — runs independently)
    runClaude({ turnKey, threadId: id, message: input.content, mode, sessionId, cwd })

    return reply.send({ turnKey })
  })
}
