import type { FastifyInstance } from 'fastify'
import { SendMessageSchema } from '@dialocus/shared'
import type { Mode, Message } from '@dialocus/shared'
import { getDb } from '../db.js'
import { getRedis } from '../redis.js'
import { runClaude } from '../claude-runner.js'

export function registerChatRoutes({ app }: { app: FastifyInstance }): void {
  // HTTP fallback — publishes to Redis instead of writing to reply.raw directly.
  // The primary client path is WebSocket; this keeps the API testable via curl.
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

    // Set up SSE
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })

    reply.raw.write(`event: user-message\ndata: ${JSON.stringify(userMessage)}\n\n`)

    // Publish user message to Redis Stream
    const redis = getRedis()
    const streamKey = `thread:${id}:events`
    await redis.xadd(streamKey, '*', 'type', 'user-message', 'data', JSON.stringify(userMessage))
    await redis.expire(streamKey, 86400)

    // Subscribe to Redis Stream and forward events as SSE
    const subscriberRedis = redis.duplicate()
    let currentId = '$'
    let stopped = false

    const streamToSSE = async () => {
      // Use a duplicated connection with maxRetriesPerRequest: null for blocking
      while (!stopped) {
        try {
          const results = await (subscriberRedis as any).xread(
            'BLOCK', 5000,
            'COUNT', 50,
            'STREAMS', streamKey, currentId,
          ) as [string, [string, string[]][]][] | null
          if (!results) continue
          for (const [, entries] of results) {
            for (const [entryId, fields] of entries) {
              const type = fields[fields.indexOf('type') + 1]
              const data = fields[fields.indexOf('data') + 1]
              reply.raw.write(`event: ${type}\ndata: ${data}\n\n`)
              currentId = entryId
              if (type === 'done') {
                stopped = true
                break
              }
            }
            if (stopped) break
          }
        } catch {
          if (stopped) break
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
      subscriberRedis.disconnect()
      reply.raw.end()
    }

    // Start streaming SSE from Redis
    streamToSSE()

    // Spawn Claude (detached — not tied to this request)
    runClaude({ threadId: id, message: input.content, mode, sessionId, cwd })

    // If client disconnects, stop the SSE subscriber but NOT the Claude process
    req.raw.on('close', () => {
      stopped = true
    })
  })
}
