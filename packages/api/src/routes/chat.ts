import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { SendMessageSchema, StopMessageSchema } from '@dialocus/shared'
import type { Mode, Message, Attachment, Thread, GlobalConfig, Effort } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { runClaude, stopTurn } from '../claude-runner.js'
import { getConfig } from './global-config.js'
import { getDevServerLogPath } from './server.js'

// The per-thread override wins over the global chat default; a null override
// (the common case) falls back to GlobalConfig.chatModel (T-090).
export function resolveChatModel(
  { thread, config }: { thread: Pick<Thread, 'model'>; config: Pick<GlobalConfig, 'chatModel'> },
): string {
  return thread.model ?? config.chatModel
}

// Same override-wins rule for the reasoning effort (T-101).
export function resolveChatEffort(
  { thread, config }: { thread: Pick<Thread, 'effort'>; config: Pick<GlobalConfig, 'chatEffort'> },
): Effort {
  return thread.effort ?? config.chatEffort
}

export function registerChatRoutes({ app }: { app: FastifyInstance }): void {
  app.post('/api/threads/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string }
    const input = SendMessageSchema.parse(req.body)

    const thread = await getDb().collection('threads').findOne({ id })
    if (!thread) return reply.code(404).send({ error: 'Thread not found' })

    const project = await getDb().collection('projects').findOne({ id: thread.projectId })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const mode = thread.mode as Mode
    const config = await getConfig()
    const model = resolveChatModel({ thread: { model: (thread.model ?? null) as string | null }, config })
    const effort = resolveChatEffort({ thread: { effort: (thread.effort ?? null) as Effort | null }, config })
    const cwd = await resolveProjectDir({ project })
    const sessionId = thread.claudeSessionId as string | null
    const priorMessages = (thread.messages ?? []) as Message[]
    const attachments = (input.attachments ?? []) as Attachment[]
    const turnKey = uuid()

    // Store user message
    const userMessage: Message = {
      role: 'user',
      content: input.content,
      ...(attachments.length > 0 ? { attachments } : {}),
      timestamp: new Date().toISOString(),
    }
    await getDb().collection('threads').updateOne(
      { id },
      {
        $push: { messages: userMessage } as any,
        $set: { updatedAt: new Date().toISOString() },
      },
    )

    const devServerLogPath = getDevServerLogPath(thread.projectId as string) ?? undefined

    // Spawn Claude in background (not awaited — runs independently)
    runClaude({ turnKey, threadId: id, message: input.content, mode, model, effort, sessionId, cwd, priorMessages, devServerLogPath, attachments })

    return reply.send({ turnKey })
  })

  app.post('/api/threads/:id/stop', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { turnKey } = StopMessageSchema.parse(req.body)

    const stopped = await stopTurn({ turnKey, threadId: id })
    if (!stopped) return reply.code(404).send({ error: 'Turn not found' })

    return reply.send({ ok: true })
  })
}
